import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { AspectRatio, DesktopBridgeApi, ExportPreflight } from '@linetest/contracts';
import type { CustomSceneSources } from '@linetest/scene-runtime';

type SceneApi = Pick<
  DesktopBridgeApi,
  'readCustomScene' | 'readCustomSceneSource' | 'saveCustomSceneSource' | 'preflightExport'
>;

/** 同一作品内按路径缓存自定义画面已转译源码（含同步命中表），并提供原始源码读写与导出前预检入口。 */
export class SceneBridge {
  private readonly scenes = new Map<string, Promise<string>>();
  private readonly resolved = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private revision = 0;
  constructor(private readonly api: SceneApi) {}

  /** 订阅自定义画面源码修订号，保存新源码后通知预览画布立即重拉编译产物。 */
  subscribeRevision(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getRevision(): number {
    return this.revision;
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

  async saveCustomSceneSource(path: string, source: string): Promise<void> {
    if (!this.api.saveCustomSceneSource) throw new Error('当前环境不支持保存自定义画面源码');
    await this.api.saveCustomSceneSource(path, source);
    this.scenes.delete(path);
    this.resolved.delete(path);
    this.revision += 1;
    for (const listener of this.listeners) listener();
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
 * - 当用户在源码弹框中保存修改时自动随 `revision` 失效重拉，实现实时热刷新。
 */
export function useCustomSceneSources(
  paths: readonly string[],
  report: (error: unknown) => void,
): { sources: CustomSceneSources; pending: boolean } {
  const bridge = useContext(SceneBridgeContext);
  const [revision, setRevision] = useState(() => bridge?.getRevision() ?? 0);
  useEffect(() => {
    if (!bridge) return;
    setRevision(bridge.getRevision());
    return bridge.subscribeRevision(() => setRevision(bridge.getRevision()));
  }, [bridge]);

  const signature = `${revision}:${JSON.stringify(paths)}`;
  const [loaded, setLoaded] = useState<{
    bridge: SceneBridge;
    signature: string;
    sources: CustomSceneSources;
  }>();

  const syncSources = useMemo<CustomSceneSources | undefined>(() => {
    void revision;
    if (!paths.length) return {};
    if (!bridge) return {};
    const out: Record<string, string> = Object.create(null);
    for (const path of paths) {
      const hit = bridge.peekCustomScene(path);
      if (hit === undefined) return undefined;
      out[path] = hit;
    }
    return out;
  }, [bridge, paths, revision]);

  useEffect(() => {
    const list: string[] = JSON.parse(signature.slice(signature.indexOf(':') + 1));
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
