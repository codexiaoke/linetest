import { contextBridge, ipcRenderer } from 'electron';
import {
  AspectRatioSchema,
  AssetBinarySchema,
  AssetUnderstandingDetailSchema,
  TalkingHeadPreviewOptionsSchema,
  TalkingHeadPreviewSchema,
  VlogMontageOptionsSchema,
  VlogMontagePreviewSchema,
  BgmPresetIdSchema,
  BuiltinProviderCatalogSchema,
  CaptureEventsSchema,
  CaptureWindowSchema,
  ExportPreflightSchema,
  IdSchema,
  DesktopRequestSchema,
  ProjectCoverKindSchema,
  ProjectCoverSchema,
  ProxyDecodeFailureReportSchema,
  SfxPresetIdSchema,
  VideoProxyIndexSchema,
  WorkbenchSnapshotSchema,
  type DesktopBridgeApi,
} from '@linetest/contracts';

/** 试听桥只接受非空的 WAV 二进制载荷。 */
function parseWav(raw: unknown) {
  const { mimeType, bytes } = AssetBinarySchema.parse(raw);
  if (mimeType !== 'audio/wav' || bytes.length < 44) throw new Error('试听音频响应无效');
  return { mimeType, bytes };
}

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
  async readAssetUnderstanding(assetId, includeKeyframes = true) {
    const raw: unknown = await ipcRenderer.invoke(
      'workbench:asset-understanding',
      IdSchema.parse(assetId),
      includeKeyframes,
    );
    return AssetUnderstandingDetailSchema.parse(raw);
  },
  async previewVlogMontage(options) {
    const raw: unknown = await ipcRenderer.invoke(
      'workbench:vlog-montage-preview',
      VlogMontageOptionsSchema.parse(options),
    );
    return VlogMontagePreviewSchema.parse(raw);
  },
  async previewTalkingHeadCut(assetId, options = {}) {
    const raw: unknown = await ipcRenderer.invoke(
      'workbench:talking-head-preview',
      IdSchema.parse(assetId),
      TalkingHeadPreviewOptionsSchema.parse(options),
    );
    return TalkingHeadPreviewSchema.parse(raw);
  },
  async readVideoProxyIndex(assetId) {
    const raw: unknown = await ipcRenderer.invoke(
      'workbench:video-proxy-index',
      IdSchema.parse(assetId),
    );
    return VideoProxyIndexSchema.parse(raw);
  },
  async reportProxyDecodeFailure(report) {
    await ipcRenderer.invoke(
      'workbench:report-proxy-decode-failure',
      ProxyDecodeFailureReportSchema.parse(report),
    );
  },
  async readProjectCover(kind, directory) {
    const raw: unknown = await ipcRenderer.invoke(
      'workbench:project-cover',
      ProjectCoverKindSchema.parse(kind),
      IdSchema.parse(directory),
    );
    return raw === null ? null : ProjectCoverSchema.parse(raw);
  },
  async previewSpeechProfile(profileId, sampleText) {
    if (sampleText !== undefined && typeof sampleText !== 'string')
      throw new Error('试听示例必须是文本');
    const raw: unknown = await ipcRenderer.invoke(
      'workbench:preview-speech-profile',
      IdSchema.parse(profileId),
      sampleText,
    );
    return parseWav(raw);
  },
  async previewAudioPreset(kind, presetId) {
    if (kind !== 'sfx' && kind !== 'bgm') throw new Error('找不到音频预设类型');
    const id =
      kind === 'sfx' ? SfxPresetIdSchema.parse(presetId) : BgmPresetIdSchema.parse(presetId);
    const raw: unknown = await ipcRenderer.invoke('workbench:preview-audio-preset', kind, id);
    return parseWav(raw);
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
  async readBuiltinProviderCatalog() {
    const value: unknown = await ipcRenderer.invoke('workbench:builtin-provider-catalog');
    return BuiltinProviderCatalogSchema.nullable().parse(value);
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

type DesktopAction = 'open_settings' | 'start_capture';
let desktopActionListener: ((action: DesktopAction) => void) | undefined;
let pendingDesktopAction: DesktopAction | undefined;
// 窗口已加载但 React 仍在等首个快照时保留最近一次原生菜单操作。
ipcRenderer.on('workbench:desktop-action', (_event, action: unknown) => {
  if (action !== 'open_settings' && action !== 'start_capture') return;
  if (desktopActionListener) desktopActionListener(action);
  else pendingDesktopAction = action;
});
contextBridge.exposeInMainWorld(
  'subscribeLinetestDesktopAction',
  (listener: (action: DesktopAction) => void) => {
    desktopActionListener = listener;
    const pending = pendingDesktopAction;
    pendingDesktopAction = undefined;
    if (pending) listener(pending);
    return () => {
      if (desktopActionListener === listener) desktopActionListener = undefined;
    };
  },
);
