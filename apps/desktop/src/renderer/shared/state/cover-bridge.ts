import { createContext, useContext, useEffect, useState } from 'react';
import type { DesktopBridgeApi, ProjectCover, ProjectCoverKind } from '@linetest/contracts';

type CoverApi = Pick<DesktopBridgeApi, 'readProjectCover'>;

/** 供卡片渲染的已解码封面对象 URL 及来源标记。 */
export interface LoadedProjectCover {
  readonly url: string;
  readonly source: ProjectCover['source'];
  readonly durationTicks?: number | undefined;
}

function coverKey(kind: ProjectCoverKind, directory: string): string {
  return kind + '\0' + directory;
}

/**
 * 缓存最近作品、系列课程与课节卡片的封面对象 URL：
 * - 按宿主 `coverRevision` 自动刷新，替换或销毁时统一释放旧 `blob:` URL 避免泄漏；
 * - 并发渲染同一卡片时复用在途请求。
 */
export class CoverBridge {
  private readonly entries = new Map<
    string,
    { revision: number; value: LoadedProjectCover | null }
  >();
  private readonly pending = new Map<string, Promise<LoadedProjectCover | null>>();
  private disposed = false;

  constructor(private readonly api: CoverApi) {}

  get canRead(): boolean {
    return Boolean(this.api.readProjectCover);
  }

  /** 同步命中同一修订号的缓存结果，避免切页重挂时封面闪烁。 */
  peek(
    kind: ProjectCoverKind,
    directory: string,
    revision: number,
  ): LoadedProjectCover | null | undefined {
    const cached = this.entries.get(coverKey(kind, directory));
    return cached?.revision === revision ? cached.value : undefined;
  }

  /** 读取旧修订号的已有封面，在刷新期间继续展示以避免瞬间变回占位图。 */
  peekStale(kind: ProjectCoverKind, directory: string): LoadedProjectCover | null | undefined {
    return this.entries.get(coverKey(kind, directory))?.value;
  }

  read(
    kind: ProjectCoverKind,
    directory: string,
    revision: number,
  ): Promise<LoadedProjectCover | null> {
    if (this.disposed || !this.api.readProjectCover) return Promise.resolve(null);
    const key = coverKey(kind, directory);
    const cached = this.entries.get(key);
    if (cached?.revision === revision) return Promise.resolve(cached.value);
    const flightKey = key + '\0' + String(revision);
    const existing = this.pending.get(flightKey);
    if (existing) return existing;
    const readCover = this.api.readProjectCover;
    const task = readCover(kind, directory)
      .then((raw) => {
        if (this.disposed) return null;
        const previous = this.entries.get(key);
        if (previous && previous.revision > revision) return previous.value;
        let next: LoadedProjectCover | null = null;
        if (raw) {
          const blob = new Blob([new Uint8Array(raw.bytes)], { type: raw.mimeType });
          next = {
            url: URL.createObjectURL(blob),
            source: raw.source,
            durationTicks: raw.durationTicks,
          };
        }
        if (previous?.value?.url) URL.revokeObjectURL(previous.value.url);
        this.entries.set(key, { revision, value: next });
        return next;
      })
      .catch(() => null)
      .finally(() => {
        if (this.pending.get(flightKey) === task) this.pending.delete(flightKey);
      });
    this.pending.set(flightKey, task);
    return task;
  }

  dispose(): void {
    this.disposed = true;
    for (const item of this.entries.values()) {
      if (item.value?.url) URL.revokeObjectURL(item.value.url);
    }
    this.entries.clear();
    this.pending.clear();
  }
}

export const CoverBridgeContext = createContext<CoverBridge | undefined>(undefined);

/** 按作品/课程路径和宿主封面版本号读取封面 URL；无桥或未就绪时返回 null。 */
export function useProjectCover(
  kind: ProjectCoverKind,
  directory: string | undefined,
  revision: number,
): LoadedProjectCover | null {
  const bridge = useContext(CoverBridgeContext);
  const requestKey = directory ? `${kind}:${directory}:${revision}` : '';
  const [loaded, setLoaded] = useState<{ key: string; value: LoadedProjectCover | null }>();
  const syncValue = bridge && directory ? bridge.peek(kind, directory, revision) : undefined;

  useEffect(() => {
    if (!bridge || !bridge.canRead || !directory || syncValue !== undefined) return;
    let active = true;
    void bridge.read(kind, directory, revision).then((value) => {
      if (active) setLoaded({ key: requestKey, value });
    });
    return () => {
      active = false;
    };
  }, [bridge, kind, directory, revision, requestKey, syncValue]);

  if (!bridge || !directory) return null;
  if (syncValue !== undefined) return syncValue;
  if (loaded?.key === requestKey) return loaded.value;
  return bridge.peekStale(kind, directory) ?? null;
}
