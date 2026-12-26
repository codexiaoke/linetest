import { useContext, useEffect, useRef, useState } from 'react';
import type { AssetRecord } from '@linetest/contracts';
import { AssetReaderContext, videoMediaUrl } from '../../../shared/state';
import { Button, Dialog } from '../../../shared/ui';
import s from './MessageInline.module.css';

/** 应用内弹窗播放已导出的成片 MP4，走主进程按 jobId 鉴权的 Range 流式协议。 */
export function ExportVideoDialog({
  jobId,
  title,
  reveal,
  close,
}: {
  jobId: string;
  title: string;
  reveal?: (() => void) | undefined;
  close: () => void;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <Dialog title={title} close={close} size="wide">
      {failed ? (
        <p className={s.dialogError}>
          无法在应用内播放该成片（文件可能已移动、删除或编码格式不受支持）。
        </p>
      ) : (
        <video
          className={s.dialogVideo}
          aria-label={title}
          controls
          autoPlay
          playsInline
          preload="metadata"
          src={videoMediaUrl('export', jobId)}
          onError={() => setFailed(true)}
        />
      )}
      {reveal && (
        <div className={s.dialogFooter}>
          <Button size="xs" variant="subtle" onClick={reveal}>
            在文件夹中显示
          </Button>
        </div>
      )}
    </Dialog>
  );
}

/** 应用内弹窗预览已登记的音视频或图片素材，避免点击文件卡片仅复制路径。 */
export function AssetPreviewDialog({
  asset,
  title,
  reveal,
  close,
}: {
  asset: AssetRecord;
  title: string;
  reveal?: (() => void) | undefined;
  close: () => void;
}) {
  return (
    <Dialog title={title} close={close} size="wide">
      <Preview key={asset.id + asset.sha256} asset={asset} label={title} inDialog />
      {reveal && (
        <div className={s.dialogFooter}>
          <Button size="xs" variant="subtle" onClick={reveal}>
            在文件夹中显示
          </Button>
        </div>
      )}
    </Dialog>
  );
}

/** 只有明确的图片语法默认展开，避免文件列表和正文重复加载同一份媒体。 */
export function MediaPreview({
  asset,
  inline,
}: {
  asset: AssetRecord | undefined;
  inline: boolean;
}) {
  if (!asset || !['video', 'audio', 'image'].includes(asset.kind))
    return inline ? <span className={s.unavailable}>未找到可预览的素材</span> : null;
  if (!inline) return null;
  const name = asset.location.path.split(/[\\/]/).at(-1) || asset.id;
  return (
    <span data-copy-skip="">
      <Preview key={asset.id + asset.sha256} asset={asset} label={name} />
    </span>
  );
}

function ImagePreview({ src, label, inDialog }: { src: string; label: string; inDialog: boolean }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  if (failed) return <span className={s.unavailable}>无法预览，请检查素材文件</span>;
  if (inDialog) return <img className={s.full} src={src} alt={label} />;
  return (
    <>
      <Button className={s.preview} onClick={() => setOpen(true)} title="放大图片">
        <img alt={label} src={src} onError={() => setFailed(true)} />
      </Button>
      {open && (
        <Dialog title={label} close={() => setOpen(false)} size="wide">
          <img className={s.full} src={src} alt={label} />
        </Dialog>
      )}
    </>
  );
}

function Preview({
  asset,
  label,
  inDialog = false,
}: {
  asset: AssetRecord;
  label: string;
  inDialog?: boolean;
}) {
  const cache = useContext(AssetReaderContext);
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState(inDialog || asset.kind === 'audio');
  const placeholder = useRef<HTMLSpanElement>(null);
  // 快照会重建素材对象。同一内容沿用原地址，避免流式回复让正在试听的音频回到开头。
  const content = visible && asset.kind !== 'video' ? cache?.get(asset) : undefined;
  useEffect(() => {
    const el = placeholder.current;
    if (!el || asset.kind !== 'image' || inDialog) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        setVisible(true);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [asset.kind, inDialog]);
  // 历史对话按需解码，图片、音频复用素材缓存，视频走按需流式读取。结束预览时回收对象 URL。
  useEffect(() => {
    if (!content) return;
    let alive = true;
    let url: string | undefined;
    void content
      .blob()
      .then((blob) => {
        if (!alive) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [content]);
  if (failed) return <span className={s.unavailable}>无法预览，请检查素材文件</span>;
  if (asset.kind === 'video')
    return (
      <video
        className={inDialog ? s.dialogVideo : s.media}
        aria-label={label}
        controls
        autoPlay={inDialog}
        playsInline
        preload="metadata"
        src={videoMediaUrl('asset', asset.id)}
        onError={() => setFailed(true)}
      />
    );
  if (!visible)
    return (
      <span ref={placeholder} data-copy-skip="">
        <Button size="xs" variant="subtle" onClick={() => setVisible(true)}>
          查看图片
        </Button>
      </span>
    );
  if (!cache) return <span className={s.unavailable}>素材不可用</span>;
  if (!src) return <span role="status">正在加载…</span>;
  if (asset.kind === 'audio')
    return (
      <audio
        className={inDialog ? s.dialogAudio : s.media}
        aria-label={label}
        src={src}
        controls
        autoPlay={inDialog}
        onError={() => setFailed(true)}
      />
    );
  return <ImagePreview src={src} label={label} inDialog={inDialog} />;
}
