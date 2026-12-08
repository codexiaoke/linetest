import { contextBridge, ipcRenderer } from 'electron';
import {
  AspectRatioSchema,
  AssetBinarySchema,
  CaptureEventsSchema,
  CaptureWindowSchema,
  ExportPreflightSchema,
  IdSchema,
  DesktopRequestSchema,
  WorkbenchSnapshotSchema,
  type DesktopBridgeApi,
} from '@linetest/contracts';

const bridge: DesktopBridgeApi = {
  async listCaptureWindows() {
    const raw: unknown = await ipcRenderer.invoke('workbench:capture-windows');
    return CaptureWindowSchema.array().parse(raw);
  },
  async readCaptureEvents(assetId) {
    const raw: unknown = await ipcRenderer.invoke(
      'workbench:capture-events',
      IdSchema.parse(assetId),
    );
    return CaptureEventsSchema.parse(raw);
  },
  async readAsset(assetId) {
    const raw: unknown = await ipcRenderer.invoke('workbench:asset', IdSchema.parse(assetId));
    return AssetBinarySchema.parse(raw);
  },
  async readCustomScene(scenePath) {
    const raw: unknown = await ipcRenderer.invoke(
      'workbench:custom-scene',
      IdSchema.parse(scenePath),
    );
    if (typeof raw !== 'string') throw new Error('自定义画面编译结果无效');
    return raw;
  },
  async readCustomSceneSource(scenePath) {
    const raw: unknown = await ipcRenderer.invoke(
      'workbench:custom-scene-source',
      IdSchema.parse(scenePath),
    );
    if (typeof raw !== 'string') throw new Error('自定义画面源码读取结果无效');
    return raw;
  },
  async saveCustomSceneSource(scenePath, source) {
    await ipcRenderer.invoke(
      'workbench:custom-scene-save',
      IdSchema.parse(scenePath),
      String(source),
    );
  },
  async preflightExport(aspectRatios) {
    const raw: unknown = await ipcRenderer.invoke(
      'workbench:preflight-export',
      aspectRatios ? AspectRatioSchema.array().parse(aspectRatios) : undefined,
    );
    return ExportPreflightSchema.parse(raw);
  },
  async getSnapshot() {
    const value: unknown = await ipcRenderer.invoke('workbench:snapshot');
    return WorkbenchSnapshotSchema.parse(value);
  },
  async dispatch(request) {
    await ipcRenderer.invoke('workbench:dispatch', DesktopRequestSchema.parse(request));
  },
  subscribeSnapshot(listener) {
    // 包装函数仅交付校验后的快照，不泄露 Electron 事件；调用方可精确注销本次订阅。
    const receive = (_event: unknown, value: unknown) =>
      listener(WorkbenchSnapshotSchema.parse(value));
    ipcRenderer.on('workbench:changed', receive);
    return () => {
      ipcRenderer.off('workbench:changed', receive);
    };
  },
};
contextBridge.exposeInMainWorld('linetest', bridge);
