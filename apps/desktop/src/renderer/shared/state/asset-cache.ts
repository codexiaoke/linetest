import { createContext } from 'react';
import type { AssetRecord, DesktopBridgeApi } from '@linetest/contracts';
import { audioPeaks, pcm16Peaks } from './waveform-peaks';

type ReadAsset = NonNullable<DesktopBridgeApi['readAsset']>;

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** 一份登记内容只拉取一次。图层、波形与播放共用同一 Blob，按需缓存派生数据。 */
export class AssetContent {
  private original?: Promise<Blob>;
  private picture?: Promise<{ image: string; widthPx: number; heightPx: number }>;
  private decoded?: Promise<AudioBuffer>;
  private peaks?: Promise<ReturnType<typeof audioPeaks>>;

  constructor(
    readonly assetId: string,
    readonly sha256: string,
    private read: ReadAsset,
  ) {}

  blob() {
    return (this.original ??= this.read(this.assetId)
      .then(({ mimeType, bytes }) => new Blob([new Uint8Array(bytes)], { type: mimeType }))
      .catch((error) => {
        delete this.original;
        throw error;
      }));
  }

  image() {
    return (this.picture ??= this.blob()
      .then(async (blob) => {
        const image = await dataUrl(blob);
        const element = new Image();
        element.src = image;
        await element.decode();
        return { image, widthPx: element.naturalWidth, heightPx: element.naturalHeight };
      })
      .catch((error) => {
        delete this.picture;
        throw error;
      }));
  }

  audio() {
    // 离线解码无需打开输出设备，波形和实时播放可以复用同一份 PCM。
    return (this.decoded ??= this.blob()
      .then(async (blob) =>
        new OfflineAudioContext(1, 1, 48000).decodeAudioData(await blob.arrayBuffer()),
      )
      .catch((error) => {
        delete this.decoded;
        throw error;
      }));
  }

  waveform() {
    return (this.peaks ??= this.blob()
      .then(async (blob) => {
        if (blob.type === 'audio/wav') {
          const peaks = pcm16Peaks(await blob.arrayBuffer());
          if (peaks) return peaks;
        }
        return audioPeaks(await this.audio());
      })
      .catch((error) => {
        delete this.peaks;
        throw error;
      }));
  }
}

/** 缓存由打开的作品持有。清单删除或同 ID 换指纹时，旧请求只会完成在旧实例上。 */
export class AssetCache {
  private contents = new Map<string, AssetContent>();
  constructor(private read: ReadAsset) {}
  get(asset: AssetRecord) {
    const existing = this.contents.get(asset.id);
    if (existing?.sha256 === asset.sha256) return existing;
    const content = new AssetContent(asset.id, asset.sha256, this.read);
    this.contents.set(asset.id, content);
    return content;
  }
  retain(assets: readonly AssetRecord[]) {
    const registered = new Map(assets.map((a) => [a.id, a.sha256]));
    for (const [id, content] of this.contents) {
      if (registered.get(id) !== content.sha256) this.contents.delete(id);
    }
  }
}

/** 缺少只读桥的宿主仍可打开不含本地媒体的作品。 */
export const AssetReaderContext = createContext<AssetCache | undefined>(undefined);
