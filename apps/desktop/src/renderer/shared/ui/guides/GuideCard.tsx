import { useState } from 'react';
import { PlayCircleIcon, Tick02Icon } from '@hugeicons/core-free-icons';
import type { LibraryGuide } from '@linetest/contracts';
import { videoMediaUrl } from '../../state/video-proxies';
import { Button } from '../controls/Button';
import { Icon } from '../primitives/Icon';
import s from './GuideGallery.module.css';

function tint(id: string) {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return Math.abs(hash) % 5;
}

export function guideVideo(guide: LibraryGuide) {
  return guide.previewRevision === undefined
    ? undefined
    : videoMediaUrl('guide', guide.id, guide.previewRevision);
}

/** 卡片只按展示素材排版。悬停才装载有封面的预览，离开时卸载并回到静帧。 */
export function GuideCard({
  guide,
  selected,
  starting = false,
  open,
}: {
  guide: LibraryGuide;
  selected: boolean;
  starting?: boolean;
  open: () => void;
}) {
  const [portrait, setPortrait] = useState(false);
  const [playing, play] = useState(false);
  const [failed, fail] = useState(false);
  const src = guideVideo(guide);
  const motion = src && !failed;
  const covered = !!guide.cover || motion;
  return (
    <Button
      className={s.card}
      data-tint={tint(guide.id)}
      data-portrait={portrait}
      data-media={covered}
      data-selected={selected}
      aria-label={
        (starting ? '基于模板 ' : '查看模板 ') + guide.name + (selected ? '，当前使用' : '')
      }
      onPointerEnter={() => play(true)}
      onPointerLeave={() => play(false)}
      onClick={() => {
        play(false);
        open();
      }}
    >
      {guide.cover && (
        <img
          src={guide.cover}
          alt=""
          loading="lazy"
          onLoad={({ currentTarget: img }) => setPortrait(img.naturalHeight > img.naturalWidth)}
        />
      )}
      {motion && (playing || !guide.cover) && (
        <video
          key={playing ? 'loop' : 'still'}
          src={src}
          muted
          loop
          playsInline
          autoPlay={playing}
          preload="metadata"
          onError={() => fail(true)}
          onLoadedMetadata={({ currentTarget: video }) => {
            if (!guide.cover) setPortrait(video.videoHeight > video.videoWidth);
            if (!playing) video.currentTime = Math.min(video.duration / 4, 1);
          }}
        />
      )}
      <GuideCaption guide={guide} covered={!!covered} starting={starting} />
      {selected ? (
        <span className={s.check}>
          <Icon icon={Tick02Icon} />
        </span>
      ) : (
        motion &&
        !playing && (
          <span className={s.play}>
            <Icon icon={PlayCircleIcon} size={21} />
          </span>
        )
      )}
    </Button>
  );
}

function GuideCaption({
  guide,
  covered,
  starting,
}: {
  guide: LibraryGuide;
  covered: boolean;
  starting: boolean;
}) {
  return (
    <span className={s.caption}>
      <strong>{guide.name}</strong>
      {!covered && <span>{guide.body}</span>}
      {starting && <small>{guide.design ? '沿用排版和动效' : '只参考文字'}</small>}
    </span>
  );
}
