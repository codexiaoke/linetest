import { useRef, useState, useEffect } from 'react';
import type { LibraryGuide } from '@linetest/contracts';
import { Button } from '../controls/Button';
import { guideVideo } from './GuideGallery';
import { SegmentedControl } from '../controls/SegmentedControl';
import { Image02Icon, Delete02Icon } from '@hugeicons/core-free-icons';
import { Icon } from '../primitives/Icon';
import s from './GuideEditor.module.css';

import { DropdownMenu } from '../overlays/DropdownMenu';
import { type GuideMediaDraft, readCover, readPreview } from './guide-media-file';

function mediaSource(draft: GuideMediaDraft, item: LibraryGuide | undefined, editing: boolean) {
  const file = draft.preview;
  const source = item && guideVideo(item);
  const original = !editing && !file;
  const src = file === undefined ? source : file;
  const { cover } = draft;
  const label = original ? '原版样片' : '我的样片';
  const coverLabel = !editing && item?.cover === cover ? '原版封面' : '我的封面';
  return { src, original, cover, label, coverLabel };
}

/** 左侧只展示现有媒体。底稿样片不会进入副本，换封面也不会修改原文件。 */
function MediaStage({
  draft,
  item,
  editing,
  upload,
}: {
  draft: GuideMediaDraft;
  item: LibraryGuide | undefined;
  editing: boolean;
  upload: () => void;
}) {
  const [mode, setMode] = useState<'cover' | 'video'>('cover');
  const [failed, fail] = useState<Uint8Array | string>();
  const { src, original, cover, label, coverLabel } = mediaSource(draft, item, editing);
  const playable = !!src && failed !== src;
  const video = playable && (mode === 'video' || !cover);
  return (
    <>
      <div className={s.stage}>
        {video ? (
          <Sample src={src} label={label} fail={() => fail(src)} />
        ) : cover ? (
          <img src={cover} alt={coverLabel} />
        ) : (
          <Button className={s.drop} onClick={upload}>
            <Icon icon={Image02Icon} size={26} />
            添加封面或样片<small>也可以拖入图片或 MP4</small>
          </Button>
        )}
      </div>
      {playable && cover && (
        <SegmentedControl
          label="查看媒体"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'cover', label: coverLabel },
            { value: 'video', label },
          ]}
        />
      )}
      {src && !playable && <small role="alert">样片无法播放，请更换视频。</small>}
      {src && original && <small>原版样片仅供参考，不会复制到新模板。</small>}
      {!src && cover && <small>{coverLabel}</small>}
    </>
  );
}

/** 本地选中的文件只在观看时创建临时地址，切回封面或换文件时释放。 */
function Sample({
  src,
  label,
  fail,
}: {
  src: string | Uint8Array<ArrayBuffer>;
  label: string;
  fail: () => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof src === 'string') return;
    const url = URL.createObjectURL(new Blob([src], { type: 'video/mp4' }));
    el.src = url;
    return () => URL.revokeObjectURL(url);
  }, [src]);
  return (
    <video
      ref={ref}
      aria-label={label}
      controls
      muted
      loop
      playsInline
      src={typeof src === 'string' ? src : undefined}
      onError={fail}
    />
  );
}

export function GuideMedia({
  draft,
  change,
  busy,
  item,
  editing,
}: {
  draft: GuideMediaDraft;
  change: (next: GuideMediaDraft) => void;
  busy: (value: boolean) => void;
  item: LibraryGuide | undefined;
  editing: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const inheritedCover = !editing && draft.cover === item?.cover;
  const attached =
    draft.preview === undefined ? editing && item?.previewRevision !== undefined : !!draft.preview;
  function browse(accept: string) {
    const el = input.current;
    if (!el || reading) return;
    el.accept = accept;
    el.click();
  }
  async function pick(file?: File) {
    if (!file || reading) return;
    setReading(true);
    busy(true);
    setError('');
    const movie = file.type === 'video/mp4' || /\.mp4$/iu.test(file.name);
    try {
      if (movie) change(await readPreview(file, inheritedCover ? undefined : draft.cover));
      else if (['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
        change({ ...draft, cover: await readCover(file) });
      else setError('支持 JPG、PNG、WebP 图片和 MP4 视频。');
    } catch {
      setError(
        movie ? '请选择 32 MB 以内、可播放的 MP4。' : '请选择 16 MB 以内的 JPG、PNG 或 WebP。',
      );
    } finally {
      setReading(false);
      busy(false);
    }
  }
  const removals = [];
  if (draft.cover)
    removals.push({
      label: '移除封面',
      icon: Delete02Icon,
      run: () => change({ ...draft, cover: undefined }),
    });
  if (attached)
    removals.push({
      label: '移除样片',
      icon: Delete02Icon,
      run: () => change({ ...draft, preview: null }),
    });
  const images = 'image/jpeg,image/png,image/webp';
  return (
    <div
      className={s.media}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void pick(e.dataTransfer.files[0]);
      }}
    >
      <MediaStage
        draft={draft}
        item={item}
        editing={editing}
        upload={() => browse(images + ',video/mp4')}
      />
      <input
        ref={input}
        hidden
        type="file"
        onChange={(e) => {
          void pick(e.currentTarget.files?.[0]);
          e.currentTarget.value = '';
        }}
      />
      <div className={s.files}>
        <Button variant="subtle" disabled={reading} onClick={() => browse(images)}>
          {draft.cover ? '更换封面' : '添加封面'}
        </Button>
        <Button variant="subtle" disabled={reading} onClick={() => browse('video/mp4')}>
          {attached ? '更换样片' : '添加样片'}
        </Button>
        {!reading && removals.length > 0 && <DropdownMenu label="更多媒体操作" items={removals} />}
      </div>
      <small>{reading ? '正在读取…' : 'MP4 · 最多 32 MB'}</small>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
