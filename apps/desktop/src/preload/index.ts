import { contextBridge, ipcRenderer } from 'electron';
import {
  AssetBinarySchema,
  IdSchema,
  DesktopRequestSchema,
  WorkbenchSnapshotSchema,
  type DesktopBridgeApi,
} from '@linetest/contracts';

const bridge: DesktopBridgeApi = {
  async readAsset(assetId) {
    const raw: unknown = await ipcRenderer.invoke('workbench:asset', IdSchema.parse(assetId));
    return AssetBinarySchema.parse(raw);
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
