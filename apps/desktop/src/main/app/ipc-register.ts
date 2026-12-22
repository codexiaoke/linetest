import { ipcMain, nativeTheme, session, type IpcMainInvokeEvent, type Session } from 'electron';
import { LINETEST_MEDIA_SCHEME } from '@linetest/contracts';
import { createFilmPreview } from '../domains/export/index.js';
import { createMediaProtocolHandler } from '../domains/media/index.js';
import type { AppConfigStore } from '../infra/config/config-store.js';
import type { WorkbenchHostController } from '../workbench/workbench-controller.js';
import { WORKBENCH_SESSION_PARTITION } from './window-manager.js';

type IpcHandlerFn = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

/** 注册工作台只读协议与全部受控 IPC 处理器所需的依赖。 */
export interface RegisterWorkbenchIpcOptions {
  readonly host: WorkbenchHostController;
  readonly config: AppConfigStore;
  readonly authorize: (event: IpcMainInvokeEvent) => void;
}

function buildIpcHandlers(
  host: WorkbenchHostController,
  config: AppConfigStore,
): ReadonlyArray<readonly [string, (...args: unknown[]) => unknown]> {
  return [
    ['workbench:fetch-builtin-provider-models', (raw) => host.fetchBuiltinProviderModels(raw)],
    ['workbench:builtin-provider-catalog', () => host.readBuiltinProviderCatalog()],
    ['workbench:snapshot', () => host.getSnapshot()],
    ['workbench:asset', (raw) => host.readAsset(raw)],
    ['workbench:asset-matte', (raw) => host.readAssetMatte(raw)],
    [
      'workbench:asset-understanding',
      (raw, includeKeyframes) => host.readAssetUnderstanding(raw, includeKeyframes),
    ],
    ['workbench:video-proxy-index', (raw) => host.readVideoProxyIndex(raw)],
    ['workbench:report-proxy-decode-failure', (raw) => host.reportProxyDecodeFailure(raw)],
    [
      'workbench:project-cover',
      (rawKind, rawDirectory) => host.readProjectCover(rawKind, rawDirectory),
    ],
    ['workbench:recognize-voice', (raw) => host.recognizeVoice(raw)],
    ['workbench:preview-speech-profile', (id, text) => host.previewSpeechProfile(id, text)],
    ['workbench:preview-audio-preset', (kind, id) => host.previewAudioPreset(kind, id)],
    [
      'workbench:intake-composer-files',
      (raw) => {
        const input =
          raw && typeof raw === 'object'
            ? (raw as { paths?: string[]; mode?: 'files' | 'folder' })
            : undefined;
        return host.intakeComposerFiles(input);
      },
    ],
    [
      'workbench:save-pasted-image-asset',
      (raw) =>
        host.savePastedImageAsset(
          raw as { name: string; mimeType: 'image/png' | 'image/jpeg'; data: string },
        ),
    ],
    ['workbench:custom-scene', (raw) => host.readCustomScene(raw)],
    ['workbench:custom-scene-source', (raw) => host.readCustomSceneSource(raw)],
    ['workbench:preflight-export', (raw) => host.preflightExport(raw)],
    ['workbench:capture-windows', () => host.listCaptureWindows()],
    ['workbench:capture-events', (raw) => host.readCaptureEvents(raw)],
    [
      'workbench:dispatch',
      async (raw) => {
        const result = await host.dispatch(raw);
        if (raw && typeof raw === 'object' && 'type' in raw && raw.type === 'set_ui_theme') {
          const next = config.read().uiTheme;
          if (nativeTheme.themeSource !== next) nativeTheme.themeSource = next;
        }
        return result;
      },
    ],
  ];
}

/** 在工作台专用会话上注册只读媒体协议及全部受鉴权 IPC 处理器，返回退出时的统一清理器。 */
export function registerWorkbenchIpc(options: RegisterWorkbenchIpcOptions): () => void {
  const { host, config, authorize } = options;
  const workbenchSession: Session = session.fromPartition(WORKBENCH_SESSION_PARTITION);
  // 仅在作品窗口专用会话上注册只读视频媒体协议，退出时同步注销。
  workbenchSession.protocol.handle(
    LINETEST_MEDIA_SCHEME,
    createMediaProtocolHandler((kind, assetId, signal) =>
      host.resolveMediaStream(kind, assetId, signal),
    ),
  );
  const preview = createFilmPreview();
  const handlers = [
    ...buildIpcHandlers(host, config),
    ['workbench:film-preview', preview.render] as const,
  ];
  for (const [channel, fn] of handlers) {
    const wrapped: IpcHandlerFn = (event, ...args) => {
      authorize(event);
      return fn(...args);
    };
    ipcMain.handle(channel, wrapped);
  }
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    preview.dispose();
    for (const [channel] of handlers) ipcMain.removeHandler(channel);
    workbenchSession.protocol.unhandle(LINETEST_MEDIA_SCHEME);
  };
}
