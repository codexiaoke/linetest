import { useContext, useEffect, useRef, useState } from 'react';
import type { AssetRecord } from '@linetest/contracts';
import { AssetReaderContext, videoMediaUrl } from '../../../shared/state';
import { Button, Dialog } from '../../../shared/ui';
import s from './MessageInline.module.css';

/** 只有明确的图片语法默认展开，避免文件列表和正文重复加载同一份媒体。 */
export function MediaPreview({
  asset,
  inline,
}: {
  asset: AssetRecord | undefined;
  inline: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (!asset || !['video', 'audio', 'image'].includes(asset.kind))
    return inline ? <span className={s.unavailable}>未找到可预览的素材</span> : null;
  const action =
    asset.kind === 'audio' ? '试听音频' : asset.kind === 'video' ? '预览视频' : '查看图片';
  const name = asset.location.path.split(/[\\/]/).at(-1) || asset.id;
  return (
    <span data-copy-skip="">
      {!inline && (
        <Button size="xs" variant="subtle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? '收起预览' : action}
        </Button>
      )}
      {(open || inline) && <Preview key={asset.id + asset.sha256} asset={asset} label={name} />}
    </span>
  );
}

function Preview({ asset, label }: { asset: AssetRecord; label: string }) {
  const cache = useContext(AssetReaderContext);
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [visible, setVisible] = useState(asset.kind === 'audio');
  const placeholder = useRef<HTMLSpanElement>(null);
  // 快照会重建素材对象。同一内容沿用原地址，避免流式回复让正在试听的音频回到开头。
  const content = visible && asset.kind !== 'video' ? cache?.get(asset) : undefined;
  useEffect(() => {
    const el = placeholder.current;
    if (!el || asset.kind !== 'image') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        setVisible(true);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [asset.kind]);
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
        className={s.media}
        aria-label={label}
        controls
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
        className={s.media}
        aria-label={label}
        src={src}
        controls
        onError={() => setFailed(true)}
      />
    );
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
