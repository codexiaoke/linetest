import { createContext, useContext, useSyncExternalStore } from 'react';
import {
  LINETEST_MEDIA_SCHEME,
  type DesktopBridgeApi,
  type VideoProxyIndex,
  type VideoProxyState,
} from '@linetest/contracts';

/** 渲染层读取视频代理状态与帧映射索引的只读数据源。 */
export interface VideoProxySource {
  readonly proxies: Readonly<Record<string, VideoProxyState>>;
  /** 各视频素材进入 ready 态的递增代数，便于渲染层在主进程快速 failed→ready 批处理后仍能察觉并恢复代理。 */
  readonly readyRevisions?: Readonly<Record<string, number>>;
  readonly readIndex?: (assetId: string, sourceSha256: string) => Promise<VideoProxyIndex>;
}

const EMPTY_PROXIES: Readonly<Record<string, VideoProxyState>> = Object.freeze({});
const EMPTY_SOURCE: VideoProxySource = Object.freeze({ proxies: EMPTY_PROXIES });

type ReadVideoProxyIndex = NonNullable<DesktopBridgeApi['readVideoProxyIndex']>;

/** 主进程协议层接受的查询参数 `g` 最大值（15 位十进制非负整数上限）。 */
const MAX_MEDIA_GENERATION = 999_999_999_999_999;

/**
 * 构造只读自定义媒体协议地址；只编码素材 ID，严禁携带任何文件路径。
 * 传入非负整数 `generation` 时拼入 `?g=<generation>`：Chromium `<video>` 媒体缓存无视
 * `Cache-Control: no-store`，会按完整 URL 复用历史正向数据与 403/404 负向状态，
 * 每次新建解码器分配递增代数可确保绕过旧缓存、如实反映磁盘最新状态。
 */
export function videoMediaUrl(
  kind: 'asset' | 'proxy' | 'guide' | 'export',
  assetId: string,
  generation?: number,
): string {
  const base = `${LINETEST_MEDIA_SCHEME}://${kind}/${encodeURIComponent(assetId)}`;
  if (generation === undefined) return base;
  if (!Number.isSafeInteger(generation) || generation < 0 || generation > MAX_MEDIA_GENERATION) {
    throw new RangeError('媒体加载代数必须是非负整数');
  }
  return `${base}?g=${generation}`;
}

let activeToken: symbol | undefined;
let currentSource: VideoProxySource = EMPTY_SOURCE;
let currentProxiesKey = '{}';
const listeners = new Set<() => void>();

function notifyListeners() {
  for (const listener of listeners) listener();
}

function subscribeVideoProxies(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getVideoProxySnapshot(): VideoProxySource {
  return currentSource;
}

function createCachedIndexReader(read: ReadVideoProxyIndex): {
  readIndex: NonNullable<VideoProxySource['readIndex']>;
  prune(proxies: Readonly<Record<string, VideoProxyState>>): void;
} {
  const cache = new Map<string, Promise<VideoProxyIndex>>();
  return {
    readIndex: (assetId, sourceSha256) => {
      const key = `${assetId}:${sourceSha256}`;
      const existing = cache.get(key);
      if (existing) return existing;
      const pending = read(assetId)
        .then((index) => {
          if (index.sourceSha256 !== sourceSha256) {
            cache.delete(key);
            throw new Error('视频代理索引与当前素材指纹不一致');
          }
          return index;
        })
        .catch((error) => {
          cache.delete(key);
          throw error;
        });
      cache.set(key, pending);
      return pending;
    },
    prune(proxies) {
      for (const key of [...cache.keys()]) {
        const sep = key.lastIndexOf(':');
        if (sep <= 0) {
          cache.delete(key);
          continue;
        }
        const assetId = key.slice(0, sep);
        const sourceSha256 = key.slice(sep + 1);
        const state = proxies[assetId];
        if (state?.status !== 'ready' || state.sourceSha256 !== sourceSha256) {
          cache.delete(key);
        }
      }
    },
  };
}

/**
 * 由主工作台快照订阅入口同步挂载只读代理索引桥与最新快照状态。
 * 卸载时按会话令牌回收，避免切换或测试残留旧作品状态。
 */
export function attachVideoProxyStore(read?: ReadVideoProxyIndex) {
  const token = Symbol('video-proxy-store');
  activeToken = token;
  const reader = read ? createCachedIndexReader(read) : undefined;
  const readIndex = reader?.readIndex;
  let previousProxies: Readonly<Record<string, VideoProxyState>> = EMPTY_PROXIES;
  let readyRevisions: Record<string, number> = {};
  currentProxiesKey = '{}';
  currentSource = readIndex ? { proxies: EMPTY_PROXIES, readyRevisions, readIndex } : EMPTY_SOURCE;
  notifyListeners();

  return {
    snapshot() {
      return activeToken === token ? currentSource : EMPTY_SOURCE;
    },
    update(proxies: Readonly<Record<string, VideoProxyState>>) {
      if (activeToken !== token) return;
      reader?.prune(proxies);
      let nextRevisions = readyRevisions;
      for (const [assetId, state] of Object.entries(proxies)) {
        const previous = previousProxies[assetId];
        if (
          state.status === 'ready' &&
          (previous?.status !== 'ready' || previous.sourceSha256 !== state.sourceSha256)
        ) {
          if (nextRevisions === readyRevisions) nextRevisions = { ...readyRevisions };
          nextRevisions[assetId] = (nextRevisions[assetId] ?? 0) + 1;
        }
      }
      previousProxies = proxies;
      readyRevisions = nextRevisions;
      const nextKey = JSON.stringify({ proxies, readyRevisions });
      if (nextKey === currentProxiesKey) return;
      currentProxiesKey = nextKey;
      currentSource = readIndex
        ? { proxies, readyRevisions, readIndex }
        : { proxies, readyRevisions };
      notifyListeners();
    },
    dispose() {
      if (activeToken !== token) return;
      activeToken = undefined;
      currentProxiesKey = '{}';
      currentSource = EMPTY_SOURCE;
      notifyListeners();
    },
  };
}

/** 可选上下文覆盖，供预览单测注入受控的视频代理状态与索引读取器。 */
export const VideoProxyContext = createContext<VideoProxySource | undefined>(undefined);

/** 订阅当前作品的视频代理状态；优先使用测试注入上下文，默认跟随主进程快照广播。 */
export function useVideoProxies(): VideoProxySource {
  const override = useContext(VideoProxyContext);
  const storeSource = useSyncExternalStore(
    subscribeVideoProxies,
    getVideoProxySnapshot,
    () => EMPTY_SOURCE,
  );
  return override ?? storeSource;
}
