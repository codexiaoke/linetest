import { contextBridge, ipcRenderer, webUtils } from 'electron';
import {
  AspectRatioSchema,
  FilmPreviewRequestSchema,
  HtmlLayoutRequestSchema,
  HtmlLayoutResponseSchema,
  AssetBinarySchema,
  AssetMatteRequestSchema,
  AssetUnderstandingDetailSchema,
  BgmPresetIdSchema,
  BuiltinProviderCatalogSchema,
  CaptureEventsSchema,
  CaptureWindowSchema,
  ComposerIntakeResultSchema,
  ExportPreflightSchema,
  IdSchema,
  DesktopRequestSchema,
  isOpenRequest,
  openResultSchemas,
  ProjectCoverKindSchema,
  ProjectCoverSchema,
  ProxyDecodeFailureReportSchema,
  SfxPresetIdSchema,
  SpeechFailureSchema,
  VoiceInputSchema,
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

// 主进程在模板请求返回前已广播新目录。此时要交付尚在合帧的快照，避免首次打开误判为空库。
const flushPendingSnapshots = new Set<() => void>();

const bridge: DesktopBridgeApi = {
  async renderFilmPreview(request) {
    const png: unknown = await ipcRenderer.invoke(
      'workbench:film-preview',
      FilmPreviewRequestSchema.parse(request),
    );
    if (
      typeof png !== 'string' ||
      !png.startsWith('data:image/png;base64,') ||
      /[^A-Za-z0-9+/=]/.test(png.slice(22))
    )
      throw new Error('成片预览位图无效');
    return png;
  },
  getPathForFile(file) {
    return webUtils.getPathForFile(file);
  },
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
  async readAssetMatte(request) {
    const raw: unknown = await ipcRenderer.invoke(
      'workbench:asset-matte',
      AssetMatteRequestSchema.parse(request),
    );
    const { mimeType, bytes } = AssetBinarySchema.parse(raw);
    if (mimeType !== 'image/png') throw new Error('人像抠像响应格式无效');
    return { mimeType, bytes };
  },
  async readAssetUnderstanding(assetId, includeKeyframes = true) {
    const raw: unknown = await ipcRenderer.invoke(
      'workbench:asset-understanding',
      IdSchema.parse(assetId),
      includeKeyframes,
    );
    return AssetUnderstandingDetailSchema.parse(raw);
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
  async recognizeVoice(input) {
    const text: unknown = await ipcRenderer.invoke(
      'workbench:recognize-voice',
      VoiceInputSchema.parse(input),
    );
    if (typeof text !== 'string' || !text.trim()) throw new Error('没有识别到语音');
    return text;
  },
  async previewSpeechProfile(profileId, sampleText) {
    if (sampleText !== undefined && typeof sampleText !== 'string')
      throw new Error('试听示例必须是文本');
    const raw: unknown = await ipcRenderer.invoke(
      'workbench:preview-speech-profile',
      IdSchema.parse(profileId),
      sampleText,
    );
    const failure = SpeechFailureSchema.safeParse(raw);
    return failure.success ? failure.data : parseWav(raw);
  },
  async previewAudioPreset(kind, presetId) {
    if (kind !== 'sfx' && kind !== 'bgm') throw new Error('找不到音频预设类型');
    const id =
      kind === 'sfx' ? SfxPresetIdSchema.parse(presetId) : BgmPresetIdSchema.parse(presetId);
    const raw: unknown = await ipcRenderer.invoke('workbench:preview-audio-preset', kind, id);
    return parseWav(raw);
  },
  async intakeComposerFiles(input) {
    const raw: unknown = await ipcRenderer.invoke('workbench:intake-composer-files', input);
    return ComposerIntakeResultSchema.parse(raw);
  },
  async savePastedImageAsset(input) {
    const raw: unknown = await ipcRenderer.invoke('workbench:save-pasted-image-asset', input);
    if (!raw || typeof raw !== 'object') throw new Error('保存参考图失败');
    const rec = raw as { assetId?: unknown; label?: unknown };
    if (typeof rec.assetId !== 'string' || typeof rec.label !== 'string') {
      throw new Error('保存参考图响应无效');
    }
    return { assetId: rec.assetId, label: rec.label };
  },
  async readHtmlLayout(request) {
    const { digest, ...query } = HtmlLayoutRequestSchema.parse(request);
    const raw: unknown = await ipcRenderer.invoke('workbench:custom-scene', query);
    const response = HtmlLayoutResponseSchema.nullable().parse(raw);
    return response?.digest === digest ? response.layout : null;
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
  async preflightExport(aspectRatios) {
    const raw: unknown = await ipcRenderer.invoke(
      'workbench:preflight-export',
      aspectRatios ? AspectRatioSchema.array().parse(aspectRatios) : undefined,
    );
    return ExportPreflightSchema.parse(raw);
  },
  async fetchBuiltinProviderModels(input) {
    const request = DesktopRequestSchema.parse({ type: 'fetch_builtin_provider_models', ...input });
    if (request.type !== 'fetch_builtin_provider_models') throw new Error('无效的模型列表请求');
    const params = { provider: request.provider, preserveSecret: request.preserveSecret };
    const result: unknown = await ipcRenderer.invoke(
      'workbench:fetch-builtin-provider-models',
      params,
    );
    return IdSchema.max(256).array().parse(result);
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
    const input = DesktopRequestSchema.parse(request);
    const result: unknown = await ipcRenderer.invoke('workbench:dispatch', input);
    if (isOpenRequest(input)) return openResultSchemas[input.type].parse(result);
    if (
      (input.type === 'refresh_template_catalog' && input.guidesOnly) ||
      input.type === 'save_creative_guide' ||
      input.type === 'delete_creative_guide'
    ) {
      for (const flush of flushPendingSnapshots) flush();
    }
  },
  subscribeSnapshot(listener) {
    // IPC 可能分属不同任务，用一个帧间隔合并；窗口隐藏时也要继续交付录制状态。
    let latest: unknown;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
      const value = latest;
      latest = undefined;
      listener(WorkbenchSnapshotSchema.parse(value));
    };
    const receive = (_event: unknown, value: unknown) => {
      latest = value;
      timer ??= setTimeout(flush, 16);
    };
    flushPendingSnapshots.add(flush);
    ipcRenderer.on('workbench:changed', receive);
    return () => {
      flushPendingSnapshots.delete(flush);
      ipcRenderer.off('workbench:changed', receive);
      clearTimeout(timer);
      latest = undefined;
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
