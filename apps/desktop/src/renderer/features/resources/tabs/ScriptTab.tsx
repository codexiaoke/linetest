import { useMemo } from 'react';
import { AnchorIcon } from '@hugeicons/core-free-icons';
import type { NarrationWord } from '@linetest/contracts';
import {
  activeTake,
  clockTime,
  ELEMENT_CLIP_NAMES,
  narrationLines,
  timecode,
  type WorkView,
} from '../../../shared/model';
import { Badge, Button, Icon } from '../../../shared/ui';
import { primitives as ui } from '../../../shared/styles';
import { ReferenceButton } from '../components/ReferenceButton';
import type { ResourcePanelProps } from '../model/types';
import s from './ScriptTab.module.css';

function scriptLines(view: WorkView) {
  const timings = new Map(view.timeline.clips.map((t) => [t.clipId, t]));
  const unresolved = new Set(view.timeline.unresolved.map((u) => u.clipId));
  const visuals = view.work.tracks
    .flatMap((track) => {
      if (track.kind !== 'main' && track.kind !== 'overlay') return [];
      return track.clips.flatMap((clip) => {
        const timing = timings.get(clip.id);
        const payload = activeTake(clip)?.payload;
        const object =
          payload?.kind === 'primitive_scene' && payload.objects.length === 1 && payload.objects[0];
        const label =
          object && object.kind !== 'pack_widget'
            ? ELEMENT_CLIP_NAMES[object.kind]
            : clip.title || '关联画面';
        return timing ? [{ kind: track.kind, clip, label, timing }] : [];
      });
    })
    .sort((a, b) => a.timing.range.startTick - b.timing.range.startTick);
  return narrationLines(view).map((line) => {
    const { startTick, endTick } = line.timing.range;
    const links = visuals.flatMap(({ kind, clip, label, timing }) => {
      if (kind === 'main' && timing.range.startTick < endTick && timing.range.endTick > startTick)
        return [{ clip, label, timing, word: '' }];
      const anchor = clip.anchor;
      if (kind !== 'overlay' || anchor?.targetClipId !== line.clip.id || unresolved.has(clip.id))
        return [];
      // 宿主先解析具名节点；同 ID 的词不能被误认为该叠加层的挂靠目标。
      if (line.clip.cues.some((cue) => cue.id === anchor.cueId)) return [];
      const word = line.payload.words.find((w) => w.id === anchor.cueId);
      return word ? [{ clip, label, timing, word: word.text }] : [];
    });
    return { ...line, links };
  });
}

/** 保留未标时的字词和标点；重复词依次匹配。对齐稿与原文不同时，另示当前口播词。 */
function SpokenText({
  text,
  words,
  localTick,
}: {
  text: string;
  words: readonly NarrationWord[];
  localTick: number;
}) {
  if (localTick < 0) return text;
  const current = words.findIndex(
    (word) => word.startTick <= localTick && localTick < word.endTick,
  );
  const word = words[current];
  if (!word) return text;
  let cursor = 0;
  for (const previous of words.slice(0, current)) {
    const offset = text.indexOf(previous.text, cursor);
    if (offset !== -1) cursor = offset + previous.text.length;
  }
  const offset = text.indexOf(word.text, cursor);
  if (offset === -1)
    return (
      <>
        {text}
        <small className={s.alternateWord}>
          当前词 <mark>{word.text}</mark>
        </small>
      </>
    );
  return (
    <>
      {text.slice(0, offset)}
      <mark>{word.text}</mark>
      {text.slice(offset + word.text.length)}
    </>
  );
}

/** 字幕、当前词和关联画面都按宿主解析的实际时间展示，点击定位到对应入帧。 */
export function ScriptTab({ view, tick, select }: ResourcePanelProps) {
  const lines = useMemo(() => scriptLines(view), [view]);
  const mediaAudio = useMemo(() => {
    const timing = new Map(view.timeline.clips.map((item) => [item.clipId, item]));
    return view.work.tracks.flatMap(({ clips }) =>
      clips.flatMap((clip) => {
        const take = activeTake(clip)?.payload;
        const time = timing.get(clip.id);
        return take?.kind === 'media' && take.stream === 'audio' && time ? [{ clip, time }] : [];
      }),
    );
  }, [view.timeline, view.work.tracks]);
  return (
    <>
      {!lines.length && <p className={s.empty}>暂无字幕</p>}
      {lines.map(({ clip, payload, timing, links }) => {
        const current = timing.range.startTick <= tick && tick < timing.range.endTick;
        return (
          <article key={clip.id} className={s.line} aria-current={current ? 'time' : undefined}>
            <Button
              className={s.sentence}
              title={clip.title || '字幕'}
              onClick={() => select(clip.id, timing.startFrame)}
            >
              <span className={s.stamp} title={timecode(timing.range.startTick)}>
                {clockTime(timing.range.startTick)}
              </span>
              <span>
                <SpokenText
                  text={payload.text}
                  words={payload.words}
                  localTick={current ? tick - timing.range.startTick : -1}
                />
              </span>
              {payload.secondaryText && (
                <span className={s.secondary}>{payload.secondaryText}</span>
              )}
            </Button>
            <div className={s.actions}>
              {payload.assetId ? <Badge tone="success">已配音</Badge> : <Badge>未配音</Badge>}
              <ReferenceButton
                target={{ kind: 'clip', clipId: clip.id }}
                text={payload.text || clip.title}
                name={'字幕 ' + payload.text}
              />
            </div>
            {links.length > 0 && (
              <div className={s.links}>
                {links.map(({ clip: visual, label, timing: visualTime, word }) => (
                  <Button
                    key={visual.id}
                    size="xs"
                    variant="subtle"
                    className={s.linkJump}
                    data-anchored={word ? 'true' : undefined}
                    title={'跳到画面：' + (visual.title || label)}
                    onClick={() => select(visual.id, visualTime.startFrame)}
                  >
                    {word && (
                      <>
                        <Icon icon={AnchorIcon} size={11} />
                        {word} ·{' '}
                      </>
                    )}
                    {label}
                  </Button>
                ))}
              </div>
            )}
          </article>
        );
      })}
      {mediaAudio.length > 0 && <h3>导入音频</h3>}
      {mediaAudio.map(({ clip, time }) => (
        <article key={clip.id} className={s.line}>
          <Button className={s.sentence} onClick={() => select(clip.id, time.startFrame)}>
            <span className={s.stamp} title={timecode(time.range.startTick)}>
              {clockTime(time.range.startTick)}
            </span>
            <span>{clip.title || '导入音频'}</span>
          </Button>
          <ReferenceButton
            target={{ kind: 'clip', clipId: clip.id }}
            text={clip.title}
            name={'音频片段 ' + clip.title}
          />
        </article>
      ))}
      {view.timeline.unresolved.length > 0 && (
        <div className={ui.warning + ' ' + s.unresolved}>
          有些片段原本跟着的词或时间点找不到了，可以让导演重新对齐。
        </div>
      )}
    </>
  );
}

export { ScriptTab as SubtitlesTab };
