import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { ClipView, DraftReference, Send, WorkView } from '../../../shared/model';

/** 各资源分组共享当前作品投影、播放头、宿主命令与拍演示入口。 */
export interface ResourcePanelProps {
  view: WorkView;
  templates: WorkbenchSnapshot['templates'];
  /** 写入可编辑草稿并可选挂载结构化模板引用芯片，发送时机由创作者决定。 */
  onUseTemplateWithDirector?: (prompt: string, reference?: DraftReference) => void;
  clip: ClipView | undefined;
  send: Send;
  tick: number;
  seek: (frame: number) => void;
  select: (id: string, frame: number) => void;
  templateNotice?: string | undefined;
  importNotice?: string | undefined;
  assetAnalysis?: WorkbenchSnapshot['assetAnalysis'] | undefined;
  openRecognitionSettings?: (() => void) | undefined;
  onOpenCapture?: () => void;
  plugins?: WorkbenchSnapshot['plugins'];
  speechProfiles?: WorkbenchSnapshot['speechProfiles'];
  activeSpeechProfileId?: WorkbenchSnapshot['activeSpeechProfileId'];
}

/** 视觉素材抽屉与审校授权列表共用的资产类型中文名称。 */
export const MEDIA_TYPES = {
  video: '视频',
  image: '图片',
  audio: '音频',
  font: '字体',
  image_sequence: '图像序列',
  model_3d: '3D 模型',
} as const;
