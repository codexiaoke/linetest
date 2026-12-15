/** seek 向后微移 0.1 毫秒，避开 Chromium 截断 `currentTime` 落到前一帧；须与预览 `video-frames.ts` 同名常量一致。 */
const VIDEO_SEEK_NUDGE_SECONDS = 0.0001;

const videoAssets = new Map<string, { video: HTMLVideoElement; url: string }>();

function waitVideoEvent(video: HTMLVideoElement, event: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (error?: unknown) => {
      clearTimeout(timer);
      video.removeEventListener(event, onReady);
      video.removeEventListener('error', onError);
      if (error) reject(error);
      else resolve();
    };
    const onReady = () => done();
    const onError = () => done(new Error(video.error?.message || '离屏视频解码失败'));
    const timer = setTimeout(() => done(new Error('离屏视频解码超时')), 15_000);
    video.addEventListener(event, onReady);
    video.addEventListener('error', onError);
  });
}

/** 仅在无外部 FFmpeg 时将视频素材加载进离屏页解码精确源帧。 */
export async function loadVideoAsset(
  assetId: string,
  mimeType: string,
  bytesBase64: string,
): Promise<void> {
  if (videoAssets.has(assetId)) return;
  const bytes = Uint8Array.from(atob(bytesBase64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  const loaded = waitVideoEvent(video, 'loadeddata');
  video.src = url;
  try {
    await loaded;
    videoAssets.set(assetId, { video, url });
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

/** 跳转到指定秒数并绘制当前视频帧为 PNG dataURL。 */
export async function decodeVideoFrame(assetId: string, seconds: number) {
  const entry = videoAssets.get(assetId);
  if (!entry) throw new Error('离屏视频素材尚未加载：' + assetId);
  const { video } = entry;
  const maxTime =
    Number.isFinite(video.duration) && video.duration > 0 ? video.duration - 0.0001 : 0;
  const target = Math.max(0, Math.min(seconds + VIDEO_SEEK_NUDGE_SECONDS, maxTime));
  if (video.seeking || Math.abs(video.currentTime - target) > 0.0001) {
    const seeked = waitVideoEvent(video, 'seeked');
    video.currentTime = target;
    await seeked;
  }
  const widthPx = Math.max(1, video.videoWidth);
  const heightPx = Math.max(1, video.videoHeight);
  const canvas = document.createElement('canvas');
  canvas.width = widthPx;
  canvas.height = heightPx;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建离屏视频取帧画布');
  ctx.drawImage(video, 0, 0, widthPx, heightPx);
  return { dataUrl: canvas.toDataURL('image/png'), widthPx, heightPx };
}

/** 单独绘制到白底，保留原图宽高供导演换算坐标。图片解码、缩放和压缩均不阻塞主进程。 */
export async function inspectImage(bytes: Uint8Array<ArrayBuffer>) {
  const bitmap = await createImageBitmap(new Blob([bytes]));
  try {
    const { width, height } = bitmap;
    const scale = Math.min(1, 2000 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建图片画布');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', 0.9);
    return { width, height, data: url.slice('data:image/jpeg;base64,'.length) };
  } finally {
    bitmap.close();
  }
}
