import { memo, useImperativeHandle, useMemo, useState, type Ref } from 'react';
import type { CanvasSelectionContext, WorkbenchSnapshot } from '@linetest/contracts';
import {
  auditionTracks,
  frameTick,
  timecode,
  viewport,
  type Audition,
  type ClipView,
  type Send,
  type WorkView,
} from '../../shared/model';
import { workKey } from '../../shared/state';
import { usePreparedScenes } from './hooks/usePreparedScenes';
import { SceneViewport } from './SceneViewport';
import { CandidateCompareView } from './ui/CandidateCompareView';
import { PortraitControls } from './ui/PortraitControls';
import { PreviewToolsBar } from './ui/PreviewToolsBar';
import { TeleprompterBar } from './ui/TeleprompterBar';
import { TransportButtons } from './ui/TransportButtons';
import { useAudioPlayback } from './useAudioPlayback';
import { usePlaybackTransport } from './usePlaybackTransport';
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
  selection?: CanvasSelectionContext | undefined;
  clip: ClipView | undefined;
  scrubbing?: boolean;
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

function resolveComparePair(
  clip: ClipView | undefined,
  pair: readonly string[],
): { first: string | undefined; second: string | undefined } {
  if (!clip) return { first: undefined, second: undefined };
  const first = clip.takes.find((t) => t.id === pair[0])?.id ?? clip.activeTakeId;
  const second =
    clip.takes.find((t) => t.id === pair[1] && t.id !== first)?.id ??
    clip.takes.find((t) => t.id !== first)?.id;
  return { first, second };
}

function nextComparePair(
  slotIndex: number,
  nextId: string,
  first: string,
  second: string,
): [string, string] {
  if (slotIndex === 0) return [nextId, nextId === second ? first : second];
  return [nextId === first ? second : first, nextId];
}

function formatClock(ticks: number): string {
  return timecode(ticks).split('.')[0] ?? '00:00';
}

/** 单帧、同帧双候选与播放传输栏共用同一播放头，视觉检查只绘制在工作台叠层。 */
export const PreviewMonitor = memo(function PreviewMonitor({
  view,
  audition,
  selection,
  clip,
  frame,
  scrubbing = false,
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
  const [smallSpeaker, setSmallSpeaker] = useState(false);
  const preparation = usePreparedScenes(view.work, view.timeline, report);
  const tracks = useMemo(
    () => auditionTracks(view.work.tracks, audition),
    [view.work.tracks, audition],
  );
  useAudioPlayback({
    scene: preparation?.scene ?? null,
    assets: view.work.assets,
    tracks,
    audioMix: view.work.audioMix,
    origin: transport.origin,
    muted,
    smallSpeaker,
    report,
  });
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
  const [mode, setMode] = useState<'normal' | 'box' | 'compare'>('normal');
  const [inspect, setInspect] = useState(false);
  const [pair, setPair] = useState<string[]>([]);
  const [normalIssues, setNormalIssues] = useState(0);
  const [leftIssues, setLeftIssues] = useState(0);
  const [rightIssues, setRightIssues] = useState(0);

  const canCompare = Boolean(clip && clip.takes.length >= 2);
  const comparing = mode === 'compare' && canCompare;
  const { first, second } = resolveComparePair(clip, pair);
  const issueCount = comparing ? leftIssues + rightIssues : normalIssues;
  const tick = frameTick(transport.frame, view.work.fps);
  const totalTick = frameTick(frameCount, view.work.fps);
  const v = viewport(view.work.aspectRatio);
  // 前台像素只在同一作品、同一次试看内保留，切换来源时连同解码器和在途导航一起卸载。
  const scope =
    view.status === 'preview'
      ? JSON.stringify([workKey(view), view.cardId, view.planId])
      : workKey(view);

  return (
    <section className={s.preview} aria-label="成片监看">
      {comparing && clip && first && second ? (
        <div key={scope} className={s.comparison}>
          {(['A', 'B'] as const).map((slot, i) => (
            <CandidateCompareView
              key={slot}
              clip={clip}
              view={view}
              slot={slot}
              takeId={i === 0 ? first : second}
              change={(id) => setPair(nextComparePair(i, id, first, second))}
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
          key={scope}
          scrubbing={scrubbing}
          work={view.work}
          preparation={preparation}
          frame={transport.frame}
          playing={transport.playing}
          clip={clip}
          onIssueCount={setNormalIssues}
          interactive
          selection={selection}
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
          <strong>{formatClock(tick)}</strong>
          <small>/ {formatClock(totalTick)}</small>
        </div>
        <TransportButtons
          transport={transport}
          muted={muted}
          toggleMute={() => setMuted(!muted)}
          smallSpeaker={smallSpeaker}
          toggleSmallSpeaker={() => setSmallSpeaker(!smallSpeaker)}
        />
        <PreviewToolsBar
          boxing={mode === 'box'}
          inspect={inspect}
          issueCount={issueCount}
          canCompare={canCompare}
          comparing={comparing}
          onToggleBox={() => {
            transport.seek(transport.frame);
            setMode(mode === 'box' ? 'normal' : 'box');
          }}
          onToggleInspect={() => setInspect(!inspect)}
          onToggleCompare={() => setMode(comparing ? 'normal' : 'compare')}
        />
      </footer>
      {prompter && <TeleprompterBar view={view} tick={tick} close={closePrompter} />}
    </section>
  );
});
