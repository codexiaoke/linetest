/// <reference types="node" />
// 宿主提供标准 AbortSignal；SDK 只接收此信号，不导入任何系统模块。
import type { z } from 'zod';
import type {
  AssetRecord,
  CustomScene,
  FrameIndex,
  NarrationWord,
  RationalFps,
} from '@linetest/contracts';

/** 可挂载到 ACP 的工具。宿主在执行前校验输入和确认状态，并校验插件返回值。 */
export interface PluginTool<
  Input extends z.ZodType = z.ZodType,
  Output extends z.ZodType = z.ZodType,
> {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Input;
  readonly outputSchema: Output;
  readonly requiresConfirmation?: boolean;
  execute(input: z.output<Input>, signal: AbortSignal): Promise<z.input<Output>>;
}

/** 由宿主接收入库的媒体字节，指纹与登记路径由入库管线决定。 */
export interface PluginMedia {
  filename: string;
  kind: AssetRecord['kind'];
  bytes: Uint8Array;
}

/** 素材挑选卡先展示来源标识，选择后再按同一标识拉取内容。 */
export interface MediaSearchItem {
  id: string;
  title: string;
  kind: AssetRecord['kind'];
  previewUrl?: string;
}

interface PluginBase {
  readonly id: string;
  readonly tools: readonly PluginTool[];
  /** 卸载后释放插件自有资源，只调用一次，清理错误交由宿主展示。 */
  dispose?(): void | Promise<void>;
}

/** 媒体源槽位负责检索和按来源标识拉取原件；请求可随会话取消。 */
export interface MediaSourcePlugin extends PluginBase {
  readonly kind: 'media_source';
  search(query: string, signal: AbortSignal): Promise<readonly MediaSearchItem[]>;
  fetch(id: string, signal: AbortSignal): Promise<PluginMedia>;
}

/** 生成式槽位的所有桥接工具强制等待创作者确认，再委托插件消耗额度。 */
export interface GenerativeMediaPlugin extends PluginBase {
  readonly kind: 'generative_media';
  readonly requiresConfirmation?: true;
  generate(prompt: string, signal: AbortSignal): Promise<PluginMedia>;
}

/** 语音槽位可合成音频、对已有录音提取词级对齐；词表沿用作品的相对 Tick 契约。 */
export interface SpeechPlugin extends PluginBase {
  readonly kind: 'speech';
  synthesize(
    text: string,
    signal: AbortSignal,
  ): Promise<{ audio: PluginMedia; words: NarrationWord[] }>;
  /** 可选的 segmentIndex 为服务提供的句段序号（从零开始），缺省时由宿主按停顿分句。 */
  align(
    audio: PluginMedia,
    signal: AbortSignal,
  ): Promise<(NarrationWord & { segmentIndex?: number })[]>;
}

type SceneValue = CustomScene['props'][string];

/** 原语包将布局准备为 JSON；抽取任意帧均从同一准备态生成 SVG，不读取时钟。 */
export interface ScenePackPlugin extends PluginBase {
  readonly kind: 'scene_pack';
  prepare(scene: SceneValue, signal: AbortSignal): Promise<SceneValue>;
  evalFrame(prepared: SceneValue, frameIndex: FrameIndex, fps: RationalFps): string;
}

/** 宿主按唯一槽位分派插件。 */
export type LinetestPlugin =
  MediaSourcePlugin | GenerativeMediaPlugin | SpeechPlugin | ScenePackPlugin;
