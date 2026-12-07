import { createContext, useContext, useEffect, useState } from 'react';
import type { AspectRatio, DesktopBridgeApi, ExportPreflight } from '@linetest/contracts';
import type { CustomSceneSources } from '@linetest/scene-runtime';

type SceneApi = Pick<DesktopBridgeApi, 'readCustomScene' | 'preflightExport'>;

/** 同一作品内按路径缓存自定义画面已转译源码，并提供只读导出前预检入口。 */
export class SceneBridge {
  private readonly scenes = new Map<string, Promise<string>>();
  constructor(private readonly api: SceneApi) {}

  readCustomScene(path: string): Promise<string> | undefined {
    if (!this.api.readCustomScene) return undefined;
    const read = this.api.readCustomScene;
    let pending = this.scenes.get(path);
    if (!pending) {
      pending = read(path).catch((error) => {
        this.scenes.delete(path);
        throw error;
      });
      this.scenes.set(path, pending);
    }
    return pending;
  }

  preflightExport(aspectRatios?: AspectRatio[]): Promise<ExportPreflight> | undefined {
    return this.api.preflightExport?.(aspectRatios);
  }
}

export const SceneBridgeContext = createContext<SceneBridge | undefined>(undefined);

/** 按当前作品引用的 custom_scene 路径加载已转译源码映射，供预览窗与离屏导出共享同一求值器。 */
export function useCustomSceneSources(
  paths: readonly string[],
  report: (error: unknown) => void,
): CustomSceneSources {
  const bridge = useContext(SceneBridgeContext);
  const signature = JSON.stringify(paths);
  const [loaded, setLoaded] = useState<{ signature: string; sources: CustomSceneSources }>({
    signature: '[]',
    sources: {},
  });
  useEffect(() => {
    const list: string[] = JSON.parse(signature);
    if (!bridge || !list.length) return;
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
      if (active) setLoaded({ signature, sources: next });
    });
    return () => {
      active = false;
    };
  }, [bridge, signature, report]);
  return loaded.signature === signature ? loaded.sources : {};
}
