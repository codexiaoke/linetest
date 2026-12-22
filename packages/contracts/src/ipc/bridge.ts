import { z } from 'zod';
import { IdSchema } from '../shared/fields.js';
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
import { WorkTargetSchema, type DesktopRequest, type VoiceInput } from './requests-session.js';
import type { ProjectCover, ProjectCoverKind, WorkbenchSnapshot } from './snapshot.js';

const notOpened = z.strictObject({ opened: z.literal(false) });
const workResult = z.discriminatedUnion('opened', [
  notOpened,
  z.strictObject({ opened: z.literal(true), target: WorkTargetSchema }),
]);
const courseResult = z.discriminatedUnion('opened', [
  notOpened,
  z.strictObject({
    opened: z.literal(true),
    target: z.strictObject({ courseDirectory: IdSchema }),
  }),
]);

/** 课节打开的是作品，不能接受课程目录代替作品身份。 */
export const openResultSchemas = {
  open_work: workResult,
  create_work: workResult,
  open_course_episode: workResult,
  open_course: courseResult,
  create_course: courseResult,
};
export type OpenRequest = Extract<DesktopRequest, { type: keyof typeof openResultSchemas }>;
/** 只描述这一次请求的去向；取消或确认失效不携带任何目标。 */
export type OpenResult = z.infer<typeof workResult | typeof courseResult>;

/** 主进程、预加载和界面共用同一组有返回值的请求。 */
export function isOpenRequest(request: DesktopRequest): request is OpenRequest {
  return Object.hasOwn(openResultSchemas, request.type);
}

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
  /** 附加画布选区时按需抓取内置字体 PNG，禁止用于连续播放。 */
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
  /** 仅打开类请求返回本次打开结果；其余请求仍无返回值，执行错误通过拒绝传递。 */
  dispatch(request: DesktopRequest): Promise<OpenResult | void>;
  subscribeSnapshot(listener: (snapshot: WorkbenchSnapshot) => void): () => void;
}
