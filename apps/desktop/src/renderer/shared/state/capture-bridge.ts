import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { AssetRecord, CaptureEvents, DesktopBridgeApi } from '@linetest/contracts';

type CaptureApi = Pick<DesktopBridgeApi, 'listCaptureWindows' | 'readCaptureEvents'>;
const EMPTY: ReadonlyMap<string, CaptureEvents> = new Map();

function eventKey(asset: AssetRecord) {
  if (asset.location.kind === 'archived' && asset.location.path.startsWith('assets/captures/'))
    return JSON.stringify([asset.id, asset.sha256]);
}

/** 每份打开的作品独享只读桥。时间轴与两侧候选共享同指纹的应答，也共享在途 IPC。 */
export class CaptureBridge {
  private events = EMPTY;
  private pending = new Map<string, Promise<void>>();
  private listeners = new Set<() => void>();
  constructor(
    private api: CaptureApi,
    readonly report: (error: unknown) => void,
  ) {}

  async listCaptureWindows() {
    if (!this.api.listCaptureWindows) throw new Error('当前桌面端不支持枚举录制窗口');
    try {
      return await this.api.listCaptureWindows();
    } catch (error) {
      // Electron 包装 IPC 异常，原生进程失败时还会在诊断前附上启动命令。
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        message
          .replace(/^Error invoking remote method 'workbench:capture-windows': (?:Error: )?/, '')
          .replace(/^Command failed:[^\n]*\n(?=\S)/, '')
          .trim(),
        { cause: error },
      );
    }
  }

  readCaptureEvents(asset: AssetRecord) {
    const key = eventKey(asset);
    if (!key || !this.api.readCaptureEvents || this.events.has(key)) return;
    let request = this.pending.get(key);
    if (!request) {
      request = this.api
        .readCaptureEvents(asset.id)
        .then((events) => {
          this.events = new Map(this.events).set(key, events);
          for (const notify of this.listeners) notify();
        })
        .finally(() => this.pending.delete(key));
      this.pending.set(key, request);
    }
    return request;
  }
  snapshot = () => this.events;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => this.listeners.delete(notify);
  };
}

/** 可选桥便于无录制能力的宿主加载普通作品。 */
export const CaptureBridgeContext = createContext<CaptureBridge | undefined>(undefined);
const emptySnapshot = () => EMPTY;
const noopSubscribe = () => () => {};

/** 只返回所选资产当前指纹的事件，旧作品或被换掉的素材即便晚到也无法进入当前画面。 */
export function useCaptureEvents(assets: readonly AssetRecord[]) {
  const bridge = useContext(CaptureBridgeContext);
  const snapshot = bridge?.snapshot ?? emptySnapshot;
  const events = useSyncExternalStore(bridge?.subscribe ?? noopSubscribe, snapshot, snapshot);
  useEffect(() => {
    let active = true;
    for (const asset of assets)
      bridge?.readCaptureEvents(asset)?.catch((error) => {
        if (active) bridge.report(error);
      });
    return () => {
      active = false;
    };
  }, [bridge, assets]);
  return useMemo(() => {
    const selected = new Map<string, CaptureEvents>();
    for (const asset of assets) {
      const key = eventKey(asset);
      const event = key && events.get(key);
      if (event) selected.set(asset.id, event);
    }
    return selected;
  }, [events, assets]);
}
