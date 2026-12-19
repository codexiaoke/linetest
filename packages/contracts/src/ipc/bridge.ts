import type { z } from 'zod';
import type { BuiltinProviderAccount, BuiltinProviderCatalog } from '../agent/config.js';
import type { ExportPreflight } from '../agent/tools/shared.js';
import type { AssetUnderstandingDetail } from '../media/analysis.js';
import type { CaptureEvents, CaptureWindow } from '../media/capture.js';
import type { SpeechFailureSchema } from '../media/speech.js';
import type { AspectRatio } from '../shared/time.js';
import type { FilmPreviewRequest, HtmlLayout, HtmlLayoutRequest } from './html-layout.js';
import type {
  AssetMatteRequest,
  ComposerIntakeResult,
  ProxyDecodeFailureReport,
  VideoProxyIndex,
} from './proxy-and-jobs.js';
import type { DesktopRequest, VoiceInput } from './requests-session.js';
import type { ProjectCover, ProjectCoverKind, WorkbenchSnapshot } from './snapshot.js';

/** 预加载层只暴露结构化请求与只读订阅；调用方卸载时须调用订阅返回的清理函数。 */
export interface DesktopBridgeApi {
  readBuiltinProviderCatalog?(): Promise<BuiltinProviderCatalog | null>;
  /** 仅从主进程拉取指定厂商账号的模型列表，允许复用已保存密钥，绝不回传凭据。 */
  fetchBuiltinProviderModels?(input: {
    provider: BuiltinProviderAccount;
    preserveSecret?: boolean;
  }): Promise<string[]>;
  getPathForFile?(file: File): string;
  listCaptureWindows?(): Promise<CaptureWindow[]>;
  readCaptureEvents?(assetId: string): Promise<CaptureEvents>;
  readAsset?(assetId: string): Promise<{ mimeType: string; bytes: Uint8Array }>;
  /** 只读返回已登记图片或视频源帧的透明前景或灰度遮罩。 */
  readAssetMatte?(
    request: AssetMatteRequest,
  ): Promise<{ mimeType: 'image/png'; bytes: Uint8Array }>;
  readAssetUnderstanding?(
    assetId: string,
    includeKeyframes?: boolean,
  ): Promise<AssetUnderstandingDetail>;
  readVideoProxyIndex?(assetId: string): Promise<VideoProxyIndex>;
  reportProxyDecodeFailure?(report: ProxyDecodeFailureReport): Promise<void>;
  readProjectCover?(kind: ProjectCoverKind, directory: string): Promise<ProjectCover | null>;
  readCustomScene?(scenePath: string): Promise<string>;
  /** 沙箱无法读取子文档字体状态，内置字体帧由导出页等待字体后返回 PNG。 */
  renderFilmPreview?(request: FilmPreviewRequest): Promise<string>;
  readHtmlLayout?(request: HtmlLayoutRequest): Promise<HtmlLayout | null>;
  readCustomSceneSource?(scenePath: string): Promise<string>;
  preflightExport?(aspectRatios?: AspectRatio[]): Promise<ExportPreflight>;
  recognizeVoice?(input: VoiceInput): Promise<string>;
  previewSpeechProfile?(
    profileId: string,
    sampleText?: string,
  ): Promise<{ mimeType: 'audio/wav'; bytes: Uint8Array } | z.infer<typeof SpeechFailureSchema>>;
  previewAudioPreset?(
    kind: 'sfx' | 'bgm',
    presetId: string,
  ): Promise<{ mimeType: 'audio/wav'; bytes: Uint8Array }>;
  intakeComposerFiles?(input?: {
    paths?: string[];
    mode?: 'files' | 'folder';
  }): Promise<ComposerIntakeResult>;
  savePastedImageAsset?(input: {
    name: string;
    mimeType: 'image/png' | 'image/jpeg';
    data: string;
  }): Promise<{ assetId: string; label: string }>;
  getSnapshot(): Promise<WorkbenchSnapshot>;
  dispatch(request: DesktopRequest): Promise<void>;
  subscribeSnapshot(listener: (snapshot: WorkbenchSnapshot) => void): () => void;
}
