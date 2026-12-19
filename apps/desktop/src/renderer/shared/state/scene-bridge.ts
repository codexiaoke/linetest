import { createContext, useContext, useLayoutEffect, useMemo, useState } from 'react';
import type {
  AspectRatio,
  DesktopBridgeApi,
  ExportPreflight,
  HtmlLayout,
  HtmlLayoutRequest,
} from '@linetest/contracts';
import type { CustomSceneSources } from '@linetest/scene-runtime';

type SceneApi = Pick<
  DesktopBridgeApi,
  | 'renderFilmPreview'
  | 'readHtmlLayout'
  | 'readCustomScene'
  | 'readCustomSceneSource'
  | 'preflightExport'
>;

/** 同一作品内按路径缓存自定义画面已转译源码（含同步命中表），并提供原始源码读取与导出前预检入口。 */
export class SceneBridge {
  private readonly scenes = new Map<string, Promise<string>>();
  private readonly resolved = new Map<string, string>();
  private readonly layouts = new Map<string, Promise<HtmlLayout | null>>();
  constructor(private readonly api: SceneApi) {}

  /** 只在当前桌面宿主上栅格化，避免把代码画面直接挂进工作台文档。 */
  renderFilmPreview(svg: string, aspectRatio: AspectRatio) {
    if (!this.api.renderFilmPreview) return Promise.reject(new Error('当前宿主缺少成片字体预览'));
    return this.api.renderFilmPreview({ svg, aspectRatio });
  }

  /** 预览只用本次作品或试看的布局快照。相同的净化界面即使光标与镜头在动也只往返一次。 */
  readHtmlLayout(key: string, request: HtmlLayoutRequest) {
    const hit = this.layouts.get(key);
    if (hit) return hit;
    const task = this.api.readHtmlLayout?.(request).catch(() => null) ?? Promise.resolve(null);
    this.layouts.set(key, task);
    // 失败只影响这次展示。再次进入该布局时允许重试，正常播放不会逐帧重发。
    void task.then((layout) => {
      if (!layout && this.layouts.get(key) === task) this.layouts.delete(key);
    });
    if (this.layouts.size > 32) {
      const first = this.layouts.keys().next();
      if (!first.done) this.layouts.delete(first.value);
    }
    return task;
  }

  /** 同步读取已加载完成的自定义画面源码，避免重挂载或切回基准态时首帧闪空。 */
  peekCustomScene(path: string): string | undefined {
    return this.resolved.get(path);
  }

  readCustomScene(path: string): Promise<string> | undefined {
    if (!this.api.readCustomScene) return undefined;
    const read = this.api.readCustomScene;
    let pending = this.scenes.get(path);
    if (!pending) {
      pending = read(path)
        .then((code) => {
          this.resolved.set(path, code);
          return code;
        })
        .catch((error) => {
          this.scenes.delete(path);
          this.resolved.delete(path);
          throw error;
        });
      this.scenes.set(path, pending);
    }
    return pending;
  }

  readCustomSceneSource(path: string): Promise<string> | undefined {
    if (this.api.readCustomSceneSource) return this.api.readCustomSceneSource(path);
    // 兼容仅实现只读编译接口的旧宿主或测试桩。
    return this.api.readCustomScene?.(path);
  }

  preflightExport(aspectRatios?: AspectRatio[]): Promise<ExportPreflight> | undefined {
    return this.api.preflightExport?.(aspectRatios);
  }
}

export const SceneBridgeContext = createContext<SceneBridge | undefined>(undefined);

/**
 * 按当前作品引用的 custom_scene 路径加载已转译源码映射：
 * - 若所有路径已同步命中缓存，立即返回 `pending: false`，避免首帧闪空；
 * - 首次异步加载期间返回 `pending: true`，供预览画布暂缓切换 iframe `key`，防止 Chromium 导航竞态黑屏；
 * - 每次进入新卡或方案试看，工作台会使用独立的 SceneBridge，避免复用旧的暂存源码。
 */
export function useCustomSceneSources(
  paths: readonly string[],
  report: (error: unknown) => void,
): { sources: CustomSceneSources; pending: boolean } {
  const bridge = useContext(SceneBridgeContext);
  const signature = JSON.stringify(paths);
  const [loaded, setLoaded] = useState<{
    bridge: SceneBridge;
    signature: string;
    sources: CustomSceneSources;
  }>();

  const syncSources = useMemo<CustomSceneSources | undefined>(() => {
    if (!paths.length) return {};
    if (!bridge) return {};
    const out: Record<string, string> = Object.create(null);
    for (const path of paths) {
      const hit = bridge.peekCustomScene(path);
      if (hit === undefined) return undefined;
      out[path] = hit;
    }
    return out;
  }, [bridge, paths]);

  useLayoutEffect(() => {
    const list: string[] = JSON.parse(signature);
    if (!bridge || !list.length || syncSources) return;
    let active = true;
    const next: Record<string, string> = Object.create(null);
    void Promise.all(
      list.map(async (path) => {
        try {
          const code = await bridge.readCustomScene(path);
          if (code !== undefined) next[path] = code;
        } catch (error) {
          if (active) report(error);
        }
      }),
    ).then(() => {
      if (active) setLoaded({ bridge, signature, sources: next });
    });
    return () => {
      active = false;
    };
  }, [bridge, signature, syncSources, report]);

  if (syncSources) return { sources: syncSources, pending: false };
  if (loaded && loaded.bridge === bridge && loaded.signature === signature)
    return { sources: loaded.sources, pending: false };
  return { sources: {}, pending: Boolean(bridge && paths.length > 0) };
}
