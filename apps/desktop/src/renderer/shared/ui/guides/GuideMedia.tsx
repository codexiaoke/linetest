import { useRef, useState } from 'react';
import { GUIDE_PREVIEW_LIMIT, isMp4Header } from '@linetest/contracts';
import { Button } from '../controls/Button';
import s from './GuidePicker.module.css';

/** 只传递重新编码的小图，保留原始横竖方向，元数据和文件路径不离开选择器。 */
function thumbnail(source: ImageBitmap | HTMLVideoElement) {
  const width = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
  const height = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx || !width || !height) throw new Error('缩略图生成失败');
  for (const edge of [720, 512, 360, 256]) {
    const scale = Math.min(1, edge / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const cover = canvas.toDataURL('image/jpeg', 0.8);
    if (cover.length <= 65536) return cover;
  }
  throw new Error('缩略图过大');
}

async function readCover(file: File) {
  if (file.size > 16 * 1024 * 1024) throw new Error('图片过大');
  const bitmap = await createImageBitmap(file);
  try {
    return thumbnail(bitmap);
  } finally {
    bitmap.close();
  }
}

/** 以真实解码确认所选 MP4 可播放；只有用户未提供封面时才取静帧。 */
async function readPreview(file: File, cover: string | undefined) {
  if (file.size > GUIDE_PREVIEW_LIMIT) throw new Error('视频过大');
  const preview = new Uint8Array(await file.arrayBuffer());
  if (!isMp4Header(preview)) throw new Error('预览格式无效');
  const video = document.createElement('video');
  const url = URL.createObjectURL(file);
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('预览解码超时')), 10000);
      const done = () => {
        clearTimeout(timer);
        if (video.error || !video.videoWidth) reject(new Error('预览解码失败'));
        else resolve();
      };
      video.onerror = done;
      // 首帧常是黑场。等到第一秒内的目标帧完成解码再截取，避免硬件解码返回空画面。
      video.onloadedmetadata = () => {
        video.currentTime = Math.min(video.duration / 4, 1);
      };
      video.onseeked = done;
      video.muted = true;
      video.src = url;
    });
    return { preview, cover: cover ?? thumbnail(video) };
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

export type GuideMediaDraft = {
  cover: string | undefined;
  preview?: Uint8Array<ArrayBuffer> | null;
};

export function GuideMedia({
  draft,
  change,
  busy,
  hasVideo,
}: {
  draft: GuideMediaDraft;
  change: (next: GuideMediaDraft) => void;
  busy: (value: boolean) => void;
  hasVideo: boolean;
}) {
  const image = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const attached = draft.preview === undefined ? hasVideo : !!draft.preview;
  async function pick(input: HTMLInputElement, movie: boolean) {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    setReading(true);
    busy(true);
    setError('');
    try {
      if (movie) {
        change(await readPreview(file, draft.cover));
      } else change({ ...draft, cover: await readCover(file) });
    } catch {
      setError(
        movie ? '请选择 32 MB 以内、可播放的 MP4。' : '请选择 16 MB 以内的 JPG、PNG 或 WebP。',
      );
    } finally {
      setReading(false);
      busy(false);
    }
  }
  return (
    <div className={s.media}>
      {draft.cover && <img src={draft.cover} alt="模板封面" />}
      <div>
        <input
          ref={image}
          hidden
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={(event) => void pick(event.currentTarget, false)}
        />
        <Button variant="subtle" disabled={reading} onClick={() => image.current?.click()}>
          {draft.cover ? '更换封面' : '添加封面'}
        </Button>
        {draft.cover && (
          <Button disabled={reading} onClick={() => change({ ...draft, cover: undefined })}>
            移除封面
          </Button>
        )}
      </div>
      <div>
        <input
          ref={video}
          hidden
          type="file"
          accept="video/mp4"
          onChange={(event) => void pick(event.currentTarget, true)}
        />
        <Button variant="subtle" disabled={reading} onClick={() => video.current?.click()}>
          {attached ? '更换预览' : '添加预览视频'}
        </Button>
        {attached ? (
          <Button disabled={reading} onClick={() => change({ ...draft, preview: null })}>
            移除预览
          </Button>
        ) : (
          <small>MP4 · 最多 32 MB</small>
        )}
      </div>
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
